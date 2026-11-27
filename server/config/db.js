import mongoose  from "mongoose";

const dbConnect = async ()=>
{
    try {
        await mongoose.connect(process.env.MONGO_URI)
        console.log("DataBase is Connected  ")
    } catch (error) {
        console.log("this is the error from the db.js")
        console.log(error.message)
    }
}

export default dbConnect